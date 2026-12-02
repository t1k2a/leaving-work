import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test } from '@playwright/test';

interface Point {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Solid {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface BaconGame {
  state: 'ready' | 'playing' | 'cleared' | 'missed';
  stage: { goal: Solid; obstacle: Solid; launchSpeedBonus: number; dish: Solid[]; solids: Solid[] };
  points: Point[];
  panAngle: number;
  stableTime: number;
  press(): boolean;
  step(): void;
}

interface GamePhysics {
  BaconGame: new (stageIndex?: number) => BaconGame;
  BACON_RADIUS: number;
  BACON_LINK: number;
  PHYSICS_STEP: number;
  GAME_WIDTH: number;
  GAME_HEIGHT: number;
  PAN: { x: number; y: number; length: number; surfaceStart: number };
}

let physics: GamePhysics;

test.beforeAll(() => {
  const html = readFileSync(resolve(__dirname, '../../../public/game/index.html'), 'utf8');
  const script = html.match(/<script id="game-physics">([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeDefined();
  physics = runInNewContext(`${script}\n({ BaconGame, BACON_RADIUS, BACON_LINK, PHYSICS_STEP, GAME_WIDTH, GAME_HEIGHT, PAN })`);
});

function ticks(game: BaconGame, count: number) {
  for (let tick = 0; tick < count; tick++) game.step();
}

function setStrip(game: BaconGame, x: number, y: number, vx = 0, vy = 0) {
  game.points.forEach((point, index) => Object.assign(point, {
    x: x + index * physics.BACON_LINK, y, vx, vy,
  }));
}

function restOnGoal(game: BaconGame) {
  const { goal } = game.stage;
  const halfLength = (game.points.length - 1) * physics.BACON_LINK / 2;
  setStrip(game, (goal.left + goal.right) / 2 - halfLength, goal.top - physics.BACON_RADIUS);
}

function position(game: BaconGame) {
  return game.points.map(({ x, y }) => ({ x, y }));
}

function hasPanSupport(game: BaconGame) {
  const { PAN, BACON_RADIUS } = physics;
  return game.points.some(({ x, y }) => x >= PAN.x + PAN.surfaceStart &&
    x <= PAN.x + PAN.length && Math.abs(y - (PAN.y - BACON_RADIUS)) < 0.2);
}

function hasGoalSupport(game: BaconGame) {
  const { goal } = game.stage;
  return game.points.some(({ x, y }) => x >= goal.left && x <= goal.right &&
    Math.abs(y - (goal.top - physics.BACON_RADIUS)) < 0.2);
}

test('T01 | フライパンとバーガーに1秒以上またがり、もう一度返してクリアできる', () => {
  const game = new physics.BaconGame();
  // Use the original gap to exercise a stable bridge without relying on the harder layout.
  const originalOffset = 84;
  const solids = [...game.stage.dish, game.stage.obstacle].map(({ left, right, ...solid }) => ({
    ...solid,
    left: left - originalOffset,
    right: right - originalOffset,
  }));
  const [goal, , , obstacle] = solids;
  game.stage = { ...game.stage, goal, obstacle, launchSpeedBonus: 0, solids };
  game.press();
  ticks(game, 79);
  game.press();
  ticks(game, 261);

  const oneSecond = Math.round(1 / physics.PHYSICS_STEP);
  for (let tick = 0; tick < oneSecond; tick++) {
    game.step();
    expect(hasPanSupport(game)).toBe(true);
    expect(hasGoalSupport(game)).toBe(true);
    expect(Math.max(...game.points.map(({ vx, vy }) => Math.hypot(vx, vy)))).toBeLessThan(physics.GAME_WIDTH * 0.05);
    expect(game.state).toBe('playing');
    expect(game.stableTime).toBe(0);
  }

  expect(game.press()).toBe(true);
  ticks(game, 360);
  expect(game.state).toBe('cleared');
  expect(hasPanSupport(game)).toBe(false);
  expect(hasGoalSupport(game)).toBe(true);
});

test('ベーコンとフライパンが縮小前の寸法に戻る', () => {
  const game = new physics.BaconGame();
  const [first] = game.points;
  const last = game.points[game.points.length - 1];
  expect(Math.hypot(last.x - first.x, last.y - first.y)).toBeCloseTo(9 * Math.hypot(10.1, 2.6));
  expect(physics.BACON_LINK).toBe(10.5);
  expect(physics.BACON_RADIUS).toBe(5);
  expect(physics.PAN.length).toBe(155);
  expect(physics.PAN.surfaceStart).toBe(40);
});

test('両ステージの初期配置でフライパンの先端からゴールまでの距離が前の配置の1.5倍になっている', () => {
  [84, 88].forEach((previousGap, stage) => {
    const game = new physics.BaconGame(stage);
    const panTip = physics.PAN.x + physics.PAN.length * Math.cos(game.panAngle);
    expect(game.stage.goal.left - panTip).toBeCloseTo(previousGap * 1.5);
  });
});

test('両ステージの料理の各段は縦横とも元の3分の2になる', () => {
  for (const stageIndex of [0, 1]) {
    const { dish, goal, solids } = new physics.BaconGame(stageIndex).stage;
    expect(goal.left).toBe(dish[0].left);
    expect(goal.top).toBe(dish[0].top);
    dish.forEach((layer, index) => {
      const scaled = solids[index];
      expect(scaled.right - scaled.left).toBeCloseTo((layer.right - layer.left) * 2 / 3);
      expect(scaled.bottom - scaled.top).toBeCloseTo((layer.bottom - layer.top) * 2 / 3);
    });
  }
});

test('パンケーキと皿の当たり判定が一緒に左右へ移動する', () => {
  const burger = new physics.BaconGame();
  const pancakes = new physics.BaconGame(1);
  const burgerLeft = burger.stage.goal.left;
  const initial = pancakes.stage.solids;
  const quarterCycle = Math.round(1.125 / physics.PHYSICS_STEP);
  burger.press();
  pancakes.press();

  for (const expectedOffset of [22, 0, -22, 0]) {
    ticks(burger, quarterCycle);
    ticks(pancakes, quarterCycle);
    expect(burger.stage.goal.left).toBe(burgerLeft);
    expect(pancakes.stage.goal.left).toBeCloseTo(initial[0].left + expectedOffset);
    pancakes.stage.solids.forEach((layer, index) => {
      expect(layer.left).toBeCloseTo(initial[index].left + expectedOffset);
      expect(layer.right).toBeCloseTo(initial[index].right + expectedOffset);
      expect(layer.top).toBe(initial[index].top);
    });
  }
});

test('動くパンケーキと一緒にベーコンが滑らず移動するとクリアできる', () => {
  const game = new physics.BaconGame(1);
  game.press();
  ticks(game, 120);
  game.press();
  ticks(game, 240);
  expect(game.stableTime).toBeGreaterThan(0);

  const landingX = game.stage.goal.left;
  const baconX = game.points[0].x;
  ticks(game, 60);
  expect(game.state).toBe('cleared');
  expect(game.stage.goal.left).toBeLessThan(landingX);
  expect(game.points[0].x).toBeLessThan(baconX);
  const plateTravel = game.stage.goal.left - landingX;
  const baconTravel = game.points[0].x - baconX;
  expect(Math.abs(baconTravel - plateTravel)).toBeLessThan(3);
  expect(hasGoalSupport(game)).toBe(true);
});

test('広がった第1面でも、フライパンに戻ったベーコンを返し直してクリアできる', () => {
  const game = new physics.BaconGame();
  game.press();
  ticks(game, 58);
  game.press();
  ticks(game, 47);

  expect(hasPanSupport(game)).toBe(true);
  expect(game.state).toBe('playing');
  expect(game.press()).toBe(true);
  ticks(game, 360);
  expect(game.state).toBe('cleared');
});

test('落下後に操作しないとフライパンを左へ滑り落ちる', () => {
  const game = new physics.BaconGame();
  const second = Math.round(1 / physics.PHYSICS_STEP);
  const centerX = () => game.points.reduce((sum, point) => sum + point.x, 0) / game.points.length;
  game.press();
  ticks(game, second);
  expect(hasPanSupport(game)).toBe(true);
  const landedX = centerX();

  ticks(game, 2 * second);
  expect(centerX()).toBeLessThan(landedX - 15);
  expect(game.state).toBe('playing');
  ticks(game, 5 * second);
  expect(game.state).toBe('missed');
});

test('T02 | 上面での安定が途切れると0.5秒を計り直し、成功時は姿勢を保存する', () => {
  const halfSecond = Math.ceil(0.5 / physics.PHYSICS_STEP);
  const fixture = new physics.BaconGame();
  fixture.press();
  restOnGoal(fixture);
  // Let the bacon settle before measuring the stability window.
  ticks(fixture, 2 * halfSecond);
  expect(fixture.state).toBe('cleared');
  const restingPose = fixture.points.map((point) => ({ ...point, vx: 0, vy: 0 }));

  const game = new physics.BaconGame();
  game.press();
  game.points = restingPose.map((point) => ({ ...point }));
  ticks(game, halfSecond - 1);
  expect(game.stableTime).toBeCloseTo(0.49, 2);
  expect(game.state).toBe('playing');

  game.points.forEach((point) => { point.vx = physics.GAME_WIDTH * 0.15; });
  game.step();
  expect(game.stableTime).toBe(0);
  game.points = restingPose.map((point) => ({ ...point }));
  ticks(game, halfSecond - 1);
  expect(game.state).toBe('playing');
  game.step();
  expect(game.stableTime).toBe(0.5);
  expect(game.state).toBe('cleared');
  expect(game.press()).toBe(false);

  const clearedPose = position(game);
  ticks(game, halfSecond * 2);
  expect(game.stableTime).toBe(0.5);
  expect(position(game)).toEqual(clearedPose);
});

test('T03 | 上側のバンズ・料理の側面・上面をかすめる動きはクリアにならない', () => {
  const game = new physics.BaconGame();
  const { goal, obstacle } = game.stage;
  const { BACON_RADIUS, BACON_LINK } = physics;
  game.press();
  setStrip(game, obstacle.left - 8, obstacle.top - BACON_RADIUS);
  ticks(game, 90);
  expect(game.points.some(({ x, y }) => x >= obstacle.left && x <= obstacle.right &&
    Math.abs(y - (obstacle.top - BACON_RADIUS)) < 0.2)).toBe(true);
  expect(game.state).toBe('playing');
  expect(game.stableTime).toBe(0);

  setStrip(game, goal.right + BACON_RADIUS + 0.1, goal.top, -120);
  game.step();
  expect(game.points[0].vx).toBeGreaterThanOrEqual(0);
  expect(game.state).toBe('playing');
  expect(game.stableTime).toBe(0);

  const stripLength = (game.points.length - 1) * BACON_LINK;
  setStrip(game, goal.left + 4 - stripLength, goal.top - BACON_RADIUS);
  game.step();
  expect(hasGoalSupport(game)).toBe(true);
  expect(game.stableTime).toBe(0);

  restOnGoal(game);
  game.points.forEach((point) => { point.vx = 240; });
  ticks(game, 4);
  expect(hasGoalSupport(game)).toBe(true);
  expect(game.state).toBe('playing');
  expect(game.stableTime).toBe(0);
});

test('T03 | 下段のパンケーキや皿に触れてもクリアにならない', () => {
  const game = new physics.BaconGame(1);
  const [, lowerPancake, , , plate] = game.stage.solids;
  for (const surface of [lowerPancake, plate]) {
    const attempt = new physics.BaconGame(1);
    attempt.press();
    setStrip(attempt, surface.right - 0.5, surface.top - physics.BACON_RADIUS);
    attempt.step();
    expect(attempt.points[0].y).toBeCloseTo(surface.top - physics.BACON_RADIUS, 1);
    expect(attempt.state).toBe('playing');
    expect(attempt.stableTime).toBe(0);
  }
});

test('T05 | 初回入力では落下だけが始まり、ベーコンに届かない返しは軌道を変えない', () => {
  const untouched = new physics.BaconGame();
  const emptyFlip = new physics.BaconGame();
  const heldPose = position(untouched);
  expect(untouched.press()).toBe(true);
  expect(emptyFlip.press()).toBe(true);
  expect(position(untouched)).toEqual(heldPose);
  const restAngle = 0;
  expect(untouched.panAngle).toBe(restAngle);
  expect(emptyFlip.press()).toBe(true);
  expect(emptyFlip.press()).toBe(false);
  ticks(untouched, 12);
  ticks(emptyFlip, 12);
  expect(emptyFlip.panAngle).toBeLessThan(restAngle);
  expect(position(emptyFlip)).toEqual(position(untouched));
  ticks(emptyFlip, 48);
  expect(emptyFlip.panAngle).toBe(restAngle);
  expect(emptyFlip.press()).toBe(true);
});

test('T06 | 帯全体が下や左右へ出ると失敗し、上へ飛んだだけでは続行する', () => {
  const { GAME_WIDTH, GAME_HEIGHT, BACON_LINK } = physics;
  const offsets = [
    { x: 20, y: GAME_HEIGHT + 100 },
    { x: -200, y: 20 },
    { x: GAME_WIDTH + 100, y: 20 },
  ];
  for (const { x, y } of offsets) {
    const game = new physics.BaconGame();
    game.press();
    setStrip(game, x, y);
    game.step();
    expect(game.state).toBe('missed');
  }

  const game = new physics.BaconGame();
  game.press();
  setStrip(game, -((game.points.length - 1) * BACON_LINK), 20);
  game.step();
  expect(game.state).toBe('playing');
  setStrip(game, 20, -1000, 0, -120);
  game.step();
  expect(game.state).toBe('playing');
});
