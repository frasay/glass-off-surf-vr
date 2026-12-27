import assert from 'node:assert/strict';
import { GameSettings } from '../src/gameSettings.js';
import { WaveField } from '../src/waveField.js';
import { SupBoard } from '../src/supBoard.js';

function testReefPeelAndShallowShelf() {
  const settings = new GameSettings();
  const wf = new WaveField(settings);
  const pts0 = wf.getActivePeelPoints(14.0);
  const pts1 = wf.getActivePeelPoints(16.0);
  assert.ok(pts0.length > 0 && pts1.length > 0, 'Expected active reef peel points');

  const dx = pts1[0].x - pts0[0].x;
  const dz = pts1[0].z - pts0[0].z;
  assert.ok(dz > 9.0, `Expected fast reef wave shoreward advance (got dz=${dz.toFixed(2)})`);
  assert.ok(dx < -10.0, `Expected right-hander peel moving toward -X (got dx=${dx.toFixed(2)})`);

  // Verify shallow coral reef shelf vs deep channel depth gradient
  const shallowDepth = wf.sampleReefDepth(24.0, 12.0);
  const channelDepth = wf.sampleReefDepth(-40.0, -30.0);
  assert.ok(shallowDepth < 3.0, `Expected shallow coral shelf < 3m (got ${shallowDepth.toFixed(2)}m)`);
  assert.ok(channelDepth > 9.0, `Expected deep outer channel > 9m (got ${channelDepth.toFixed(2)}m)`);
  console.log(`PASS 1: Reef peel & shallow shelf (dx=${dx.toFixed(2)}m, dz=${dz.toFixed(2)}m, shelf=${shallowDepth.toFixed(2)}m vs channel=${channelDepth.toFixed(2)}m)`);
}

function testCleanGlassyFace() {
  const settings = new GameSettings();
  const wf = new WaveField(settings);
  const pts = wf.getActivePeelPoints(15.0);
  assert.ok(pts.length > 0);
  const p = pts[0];
  // Sample mid-lower front face cleanly ahead of the peeling pocket
  const sample = wf.evaluateRaw(p.x - 10.0, p.z + 4.0, 15.0);
  assert.ok(sample.foam < 0.12, `Expected glassy clean face foam < 0.12 (got ${sample.foam.toFixed(3)})`);
  assert.ok(sample.faceEnergy > 0.35, `Expected strong glassy face energy > 0.35 (got ${sample.faceEnergy.toFixed(3)})`);
  console.log(`PASS 2: Glassy clean reef face (foam=${sample.foam.toFixed(3)}, energy=${sample.faceEnergy.toFixed(2)})`);
}

function testAutoDropInAndRide() {
  const settings = new GameSettings();
  const wf = new WaveField(settings);
  const board = new SupBoard(wf, null, settings);

  let maxSpeed = 0;
  const startPos = board.position.clone();
  for (let i = 0; i < 650; i++) {
    wf.step(1 / 60);
    board.step(1 / 60);
    maxSpeed = Math.max(maxSpeed, board.velocity.length());
  }
  const travel = board.position.distanceTo(startPos);
  assert.ok(maxSpeed > 8.5, `Expected fast reef drop-in speed > 8.5 m/s (got ${maxSpeed.toFixed(2)})`);
  assert.ok(travel > 24.0, `Expected long point-break travel > 24m (got ${travel.toFixed(2)}m)`);
  console.log(`PASS 3: Auto drop-in & ride (maxSpeed=${maxSpeed.toFixed(2)} m/s, travel=${travel.toFixed(2)}m)`);
}

function testRailToRailPumpBoost() {
  function runCase(pumpWave) {
    const settings = new GameSettings();
    const wf = new WaveField(settings);
    const board = new SupBoard(wf, null, settings);
    let maxPump = 0;
    let peakSpeed = 0;
    for (let i = 0; i < 520; i++) {
      wf.step(1 / 60);
      if (pumpWave && !board.isWaitingOutBack) {
        board.armCarveInput = Math.sin(i * 0.16) * 0.65;
      } else {
        board.armCarveInput = 0.0;
      }
      board.step(1 / 60);
      maxPump = Math.max(maxPump, board.pumpBoost);
      peakSpeed = Math.max(peakSpeed, board.velocity.length());
    }
    return { maxPump, peakSpeed };
  }

  const straight = runCase(false);
  const pumped = runCase(true);
  assert.ok(pumped.maxPump > 0.35, `Expected rail-to-rail carving to build pumpBoost > 0.35 (got ${pumped.maxPump.toFixed(2)})`);
  assert.ok(pumped.peakSpeed > straight.peakSpeed + 0.4, `Expected pumped speed (${pumped.peakSpeed.toFixed(2)}) > straight (${straight.peakSpeed.toFixed(2)})`);
  console.log(`PASS 4: Rail-to-rail pump boost (pump=${pumped.maxPump.toFixed(2)}, straight=${straight.peakSpeed.toFixed(2)} m/s -> pumped=${pumped.peakSpeed.toFixed(2)} m/s)`);
}

function testTriggerStallAndTrim() {
  function runWithTriggers(stall, trim) {
    const settings = new GameSettings();
    const wf = new WaveField(settings);
    const board = new SupBoard(wf, null, settings);
    let activeFrames = 0;
    let sumSpeed = 0;
    let samples = 0;
    for (let i = 0; i < 480; i++) {
      wf.step(1 / 60);
      if (!board.isWaitingOutBack) {
        activeFrames++;
        board.stallInput = stall;
        board.trimInput = trim;
      }
      board.step(1 / 60);
      if (activeFrames >= 30 && activeFrames <= 150) {
        sumSpeed += board.velocity.length();
        samples++;
      }
    }
    return samples > 0 ? sumSpeed / samples : 0;
  }

  const vStall = runWithTriggers(0.95, 0.0);
  const vNeutral = runWithTriggers(0.0, 0.0);
  const vTrim = runWithTriggers(0.0, 0.95);
  assert.ok(vStall < vNeutral - 0.9, `Expected stall (${vStall.toFixed(2)}) noticeably slower than neutral (${vNeutral.toFixed(2)})`);
  assert.ok(vTrim > vNeutral + 0.4, `Expected trim (${vTrim.toFixed(2)}) faster than neutral (${vNeutral.toFixed(2)})`);
  console.log(`PASS 5: Trigger stall/trim (stall=${vStall.toFixed(2)}, neutral=${vNeutral.toFixed(2)}, trim=${vTrim.toFixed(2)} m/s)`);
}

function testWavePresetScaling() {
  const settings = new GameSettings();
  const wf = new WaveField(settings);

  settings.wavePresetIndex = 0; // Lagoon Peel (1.8m)
  const pts0 = wf.getActivePeelPoints(15.0);
  const hLagoon = wf.sampleHeight(pts0[0].x - 5.0, pts0[0].z, 15.0);

  settings.wavePresetIndex = 3; // Outer Pass (4.2m)
  const pts3 = wf.getActivePeelPoints(15.0);
  const hOuter = wf.sampleHeight(pts3[0].x - 5.0, pts3[0].z, 15.0);

  assert.ok(hOuter > hLagoon * 1.9, `Expected Outer Pass (${hOuter.toFixed(2)}m) >> Lagoon Peel (${hLagoon.toFixed(2)}m)`);
  console.log(`PASS 6: Preset scaling (Lagoon=${hLagoon.toFixed(2)}m -> Outer Pass=${hOuter.toFixed(2)}m)`);
}

testReefPeelAndShallowShelf();
testCleanGlassyFace();
testAutoDropInAndRide();
testRailToRailPumpBoost();
testTriggerStallAndTrim();
testWavePresetScaling();
console.log('ALL GLASS OFF TESTS PASSED');
