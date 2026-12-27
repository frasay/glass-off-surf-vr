import { buildQuiverBoardMeshGroup } from './boardBuilder.js';
import * as THREE from 'three';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Glass Off — 5'10" Retro Swallowtail Twin-Fin Fish:
 * - Fast, loose, ultra-responsive rail-to-rail carving board tuned for glassy tropical reef walls.
 * - Rail-to-Rail Pump Boost: shifting rails smoothly on the wave face generates genuine momentum
 *   so you can race fast sections and whip dramatic fan-spray cutbacks.
 * - Universal Left Trigger tail stall & Right Trigger front-foot trim.
 * - Sea-glass turquoise & sunset-coral PBR fiberglass resin wrap + swept bamboo/amber twin keel fins.
 */
export class SupBoard {
  constructor(waveField, coastalEnv, settings) {
    this.waveField = waveField;
    this.coastalEnv = coastalEnv;
    this.settings = settings;

    this.boardLength = 1.78; // 5'10" 1970s swallowtail twin-fin fish
    this.boardWidth = 0.54;

    this.gravitySlopeGain = 27.5;
    this.planingBoostGain = 24.5;
    this.forwardDragCoeff = 0.13;
    this.finLateralGrip = 7.4;
    this.carveTurnGain = 0.64; // Snappier, looser twin-fin rail carving
    this.yawDamping = 3.5;
    this.maxSurfSpeed = 15.8;

    this.group = new THREE.Group();
    this.visualRoot = new THREE.Group();
    this.group.add(this.visualRoot);

    this.velocity = new THREE.Vector3();
    this.yaw = Math.PI - 0.30;
    this.yawRate = 0.0;
    this.visualPitch = 0.0;
    this.visualRoll = 0.0;
    this.deckHeightY = 0.0;

    // Pure arms-vs-horizon steering input (-1 = carve left, +1 = carve right)
    this.armCarveInput = 0.0;
    this._prevCarveInput = 0.0;
    // Rail-to-rail pump energy (0..1) — builds speed as you carve smoothly across the wall
    this.pumpBoost = 0.0;
    // Arm spread factor (0 = tucked in, 1 = wide surfer balance stance)
    this.armSpreadFactor = 0.8;
    this.assistYawInput = 0.0;
    // Analog trigger speed control: stallInput (0..1 tail brake), trimInput (0..1 front-foot drive)
    this.stallInput = 0.0;
    this.trimInput = 0.0;

    this.isWaitingOutBack = true;
    this.isRidingWave = false;
    this.isInBarrel = false;
    this.isWipedOut = false;
    this._wipeoutTimer = 0.0;
    this._bayIdleTimer = 0.0;
    this._curtainCooldown = 0.0;
    this._balance = 1.0;
    this._lastFramePos = new THREE.Vector3();

    this.onWaveCaught = null;
    this.onBarrelEntered = null;
    this.onBarrelExited = null;
    this.onFoamCurtainHit = null;
    this.onWipedOut = null;
    this.onReset = null;
    this.onBuoyBounce = null;
    this._buoyCooldown = 0.0;

    this._buildVisual();
    this._activeBoardId = this.settings ? this.settings.selectedBoardId : null;
    this._isFinlessDrift = this._activeBoardId === 'alaia-54';
    if (this.settings && this.settings.onChange) {
      this.settings.onChange(() => {
        if (this.settings.selectedBoardId && this.settings.selectedBoardId !== this._activeBoardId) {
          this.applyBoardSpec(this.settings.getBoardSpec());
        }
      });
    }
    this._buildWakeSpray();
    this.resetToLineup();

    if (this.settings) {
      this.settings.onChange(() => this.resetToLineup());
    }
  }

  get position() {
    return this.group.position;
  }

  getForwardXZ() {
    return new THREE.Vector3(-Math.sin(this.yaw), 0.0, -Math.cos(this.yaw)).normalize();
  }

  getRightXZ() {
    return new THREE.Vector3(Math.cos(this.yaw), 0.0, -Math.sin(this.yaw)).normalize();
  }

  resetToLineup() {
    const bdir = this.settings ? this.settings.breakDirection : 1.0;
    if (this.waveField) {
      const spawn = this.waveField.getLineupSpawnPosition();
      this.group.position.copy(spawn);
      this.deckHeightY = spawn.y;
    } else {
      this.group.position.set(14.0 * bdir, 0.0, -18.0);
      this.deckHeightY = 0.0;
    }

    this.yaw = Math.PI - 0.24 * bdir;
    this.yawRate = 0.0;
    this.velocity.set(0, 0, 0);
    this.visualPitch = 0.0;
    this.visualRoll = 0.0;
    this.stallInput = 0.0;
    this.trimInput = 0.0;
    this.pumpBoost = 0.0;
    this._prevCarveInput = 0.0;
    this.isWaitingOutBack = true;
    this.isRidingWave = false;
    this.isWipedOut = false;
    this._wipeoutTimer = 0.0;
    this._bayIdleTimer = 0.0;
    this._curtainCooldown = 0.0;
    this._balance = 1.0;
    this._lastFramePos.copy(this.group.position);
    this._applyVisualTransform();

    if (this.settings) {
      this.settings.recordRideFinished();
      this.settings.rideState = 'OUT BACK';
      this.settings.pumpBoost = 0.0;
      this.settings.balanceStability = 1.0;
    }
    if (this.onReset) this.onReset();
  }

  triggerWipeout(reason = 'wave') {
    if (this.isWipedOut) return;
    this.isWipedOut = true;
    this._wipeoutTimer = 1.55;
    this.isRidingWave = false;
    this.isWaitingOutBack = false;
    this.pumpBoost = 0.0;
    this.velocity.multiplyScalar(reason === 'rock' ? -0.18 : 0.28);
    if (this.settings) {
      this.settings.recordRideFinished();
      this.settings.rideState = 'WIPEOUT';
      this.settings.pumpBoost = 0.0;
    }
    if (this.onWipedOut) this.onWipedOut(reason);
  }

  step(delta) {
    if (!this.waveField) return;
    const fwd = this.getForwardXZ();
    const right = this.getRightXZ();

    const pos = this.group.position;
    const halfL = this.boardLength * 0.45;
    const halfW = this.boardWidth * 0.48;

    const sCenter = this.waveField.sampleFull(pos.x, pos.z);
    const hNose = this.waveField.sampleHeight(pos.x + fwd.x * halfL, pos.z + fwd.z * halfL);
    const hTail = this.waveField.sampleHeight(pos.x - fwd.x * halfL, pos.z - fwd.z * halfL);
    const hRight = this.waveField.sampleHeight(pos.x + right.x * halfW, pos.z + right.z * halfW);
    const hLeft = this.waveField.sampleHeight(pos.x - right.x * halfW, pos.z - right.z * halfW);

    const waveH = sCenter.height;
    const waterVel = sCenter.waterVelocity;
    const foam = sCenter.foam;
    const faceEnergy = sCenter.faceEnergy;

    // 1. Wipeout -> short splash pause -> return Out the Back
    if (this.isWipedOut) {
      this._wipeoutTimer -= delta;
      this.velocity.lerp(waterVel.clone().multiplyScalar(0.25), clamp(delta * 4.0, 0, 1));
      this.yawRate = lerp(this.yawRate, 0.0, clamp(delta * 4.0, 0, 1));
      this._finishStep(delta, waveH, hNose, hTail, hRight, hLeft, fwd, faceEnergy);
      if (this._wipeoutTimer <= 0.0) {
        this.resetToLineup();
      }
      return;
    }

    const pitchSlope = (hTail - hNose) / (2.0 * halfL);
    const rollSlope = (hLeft - hRight) / (2.0 * halfW);

    // 2. Waiting Out the Back: auto drop-in when the glass-off set lifts our swallowtail
    if (this.isWaitingOutBack) {
      const lineupPos = this.waveField.getLineupSpawnPosition();
      const bdir = this.settings ? this.settings.breakDirection : 1.0;
      const targetYaw = Math.PI - 0.24 * bdir;

      if ((faceEnergy > 0.14 && pitchSlope > 0.03) || (waveH > 0.65 && pitchSlope > 0.055)) {
        this.isWaitingOutBack = false;
        this.velocity.copy(fwd.clone().multiplyScalar(7.8));
      } else {
        pos.x = lerp(pos.x, lineupPos.x, clamp(delta * 1.8, 0, 1));
        pos.z = lerp(pos.z, lineupPos.z, clamp(delta * 1.8, 0, 1));
        this.yaw = lerp(this.yaw, targetYaw, clamp(delta * 2.5, 0, 1));
        this.velocity.multiplyScalar(Math.exp(-3.0 * delta));
        this._finishStep(delta, waveH, hNose, hTail, hRight, hLeft, fwd, faceEnergy);
        return;
      }
    }

    // 3. Active Surf Physics: Fast Reef Carving + Rail-to-Rail Pump Boost + Trigger Stall/Trim
    const stall = clamp(this.stallInput, 0.0, 1.0);
    const trim = clamp(this.trimInput, 0.0, 1.0);
    const carveSens = this.settings ? this.settings.carveSensitivity : 1.15;
    const effCarve = clamp(this.armCarveInput * carveSens, -1.5, 1.5);

    // Rail-to-Rail Pump Boost: smooth carving transitions on the wave face generate real drive!
    const carveRate = Math.abs(effCarve - this._prevCarveInput) / Math.max(delta, 0.008);
    this._prevCarveInput = effCarve;
    const onWaveSupport = faceEnergy > 0.12 || this.isRidingWave;
    if (onWaveSupport && stall < 0.25) {
      const transitionGain = clamp((carveRate - 0.35) * 0.36, 0.0, 1.2);
      const railEngageGain = Math.abs(effCarve) > 0.28 ? Math.abs(effCarve) * 0.18 : 0.0;
      this.pumpBoost = clamp(this.pumpBoost + (transitionGain + railEngageGain) * delta, 0.0, 1.0);
    }
    // Natural decay (faster if stalling tail)
    this.pumpBoost *= Math.exp(-(0.48 + stall * 1.6) * delta);

    const relVel = this.velocity.clone().addScaledVector(waterVel, -0.55);
    const vFwd = relVel.dot(fwd);
    const vLat = relVel.dot(right);
    const speedFwd = this.velocity.dot(fwd);

    const accel = new THREE.Vector3();
    const stallDriveScale = 1.0 - stall * 0.44;
    accel.addScaledVector(fwd, pitchSlope * this.gravitySlopeGain * stallDriveScale);
    accel.addScaledVector(right, rollSlope * this.gravitySlopeGain * 0.38);

    if (faceEnergy > 0.14 && pitchSlope > 0.02) {
      const catchBoost = faceEnergy * clamp(pitchSlope * 3.0, 0.24, 1.45) * this.planingBoostGain * stallDriveScale;
      accel.addScaledVector(fwd, catchBoost);
      accel.z += faceEnergy * 3.2 * stallDriveScale;
    }

    // Pump boost down-the-line surge from rail-to-rail carving!
    if (this.pumpBoost > 0.03 && onWaveSupport) {
      const waveSupport = clamp(faceEnergy * 2.2 + 0.35, 0.35, 1.0);
      accel.addScaledVector(fwd, this.pumpBoost * 4.6 * waveSupport * stallDriveScale);
    }

    // Front-foot trim (Right Trigger)
    if (trim > 0.02 && onWaveSupport) {
      const waveSupport = clamp(faceEnergy * 2.2 + 0.35, 0.35, 1.0);
      accel.addScaledVector(fwd, trim * 5.2 * waveSupport);
    }

    if (foam > 0.55) {
      accel.z += foam * 2.3;
    }

    // Hydrodynamic drag & twin-keel directional grip
    const effForwardDrag = this.forwardDragCoeff * (1.0 - trim * 0.26 - this.pumpBoost * 0.20) + stall * 1.48;
    const effQuadDrag = 0.013 * (1.0 - trim * 0.22 - this.pumpBoost * 0.18) + stall * 0.072;
    const effFinGrip = this.finLateralGrip * (1.0 + stall * 0.35);
    accel.addScaledVector(fwd, -(vFwd * effForwardDrag + vFwd * Math.abs(vFwd) * effQuadDrag));
    accel.addScaledVector(right, -(vLat * effFinGrip));

    // Snappy twin-fin carving yaw response
    const speedForCarve = clamp(Math.abs(speedFwd), 0.0, 14.0);
    const carveYawAccel = -effCarve * (0.92 + speedForCarve * this.carveTurnGain);
    const assistYawAccel = -this.assistYawInput * 1.55;

    this.yawRate += (carveYawAccel + assistYawAccel) * delta;
    this.yawRate *= Math.exp(-this.yawDamping * delta);
    this.yawRate = clamp(this.yawRate, -3.2, 3.2);
    this.yaw = wrapAngle(this.yaw + this.yawRate * delta);

    this.velocity.addScaledVector(accel, delta);
    this.velocity.y = 0.0;
    const horizSpeed = this.velocity.length();
    const effMaxSpeed = this.maxSurfSpeed + trim * 1.6 + this.pumpBoost * 2.6;
    if (horizSpeed > effMaxSpeed) {
      this.velocity.multiplyScalar(effMaxSpeed / horizSpeed);
    }

    // Rock colliders (if present)
    this._buoyCooldown = Math.max(0.0, this._buoyCooldown - delta);
    if (this.coastalEnv && this.coastalEnv.lineupBuoy) {
      const buoyPos = this.coastalEnv.lineupBuoy.position;
      const dx = pos.x - buoyPos.x;
      const dz = pos.z - buoyPos.z;
      const hullR = this.coastalEnv.lineupBuoyRadius || 1.18;
      const buoyRad = hullR + Math.max(this.boardWidth * 0.95, 0.55);
      const dist = Math.hypot(dx, dz);
      if (dist < buoyRad) {
        const nx = dist > 0.001 ? dx / dist : 0.0;
        const nz = dist > 0.001 ? dz / dist : -1.0;
        pos.x = buoyPos.x + nx * (buoyRad + 0.06);
        pos.z = buoyPos.z + nz * (buoyRad + 0.06);
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        const impactSpeed = Math.max(Math.abs(vn), this.velocity.length() * 0.5, 2.2);
        if (vn < 0.0) {
          const bounceImpulse = -1.65 * vn;
          this.velocity.x += nx * bounceImpulse;
          this.velocity.z += nz * bounceImpulse;
        }
        const newVn = this.velocity.x * nx + this.velocity.z * nz;
        if (newVn < 3.4) {
          this.velocity.x += nx * (3.4 - newVn);
          this.velocity.z += nz * (3.4 - newVn);
        }
        const crossSpin = fwd.x * nz - fwd.z * nx;
        this.yawRate = clamp(this.yawRate + Math.sign(crossSpin || 1) * 1.15, -3.2, 3.2);
        this.visualRoll = clamp(this.visualRoll + Math.sign(crossSpin || 1) * 0.22, -0.7, 0.7);
        if (this._buoyCooldown <= 0.0) {
          this._buoyCooldown = 0.45;
          if (this.coastalEnv.triggerBuoyBump) {
            this.coastalEnv.triggerBuoyBump(nx, nz, clamp(impactSpeed / 5.5, 0.5, 1.35));
          }
          if (this.onBuoyBounce) {
            this.onBuoyBounce(impactSpeed);
          }
        }
      }
    }

    if (this.coastalEnv && this.coastalEnv.rockColliders) {
      for (const rock of this.coastalEnv.rockColliders) {
        const dx = pos.x - rock.x;
        const dz = pos.z - rock.z;
        const rad = rock.r + 1.45;
        const dist = Math.hypot(dx, dz);
        if (dist < rad) {
          const nx = dist > 0.001 ? dx / dist : 0.0;
          const nz = dist > 0.001 ? dz / dist : -1.0;
          pos.x = rock.x + nx * rad;
          pos.z = rock.z + nz * rad;
          this.triggerWipeout('rock');
          break;
        }
      }
    }

    // Surfer balance & wipeout detection
    let drain = 0.0;
    const spreadBonus = 1.0 - clamp(this.armSpreadFactor, 0.0, 1.0) * 0.45;
    if (foam > 0.80 && Math.abs(effCarve) > 0.90) {
      drain += 0.68 * spreadBonus;
    }
    if (foam > 0.92 && speedFwd < 2.2) {
      drain += 0.55;
    }

    if (drain > 0.0) this._balance = Math.max(0.0, this._balance - drain * delta);
    else this._balance = Math.min(1.0, this._balance + 0.48 * delta);

    if (this._balance <= 0.02) {
      this.triggerWipeout();
    }

    // Ride state tracking
    const ridingNow =
      (faceEnergy > 0.20 && speedFwd > 3.8) ||
      (this.isRidingWave && speedFwd > 2.8 && (faceEnergy > 0.10 || foam > 0.25));
    if (ridingNow && !this.isRidingWave) {
      this.isRidingWave = true;
      if (this.settings) this.settings.wavesCaught += 1;
      if (this.onWaveCaught) this.onWaveCaught();
    } else if (!ridingNow && this.isRidingWave) {
      this.isRidingWave = false;
      this.isInBarrel = false;
      if (this.settings) this.settings.recordRideFinished();
    }

    // Cycle back out the back cleanly after riding all the way down the reef point
    if (!this.isRidingWave && !this.isWaitingOutBack && (pos.z > 172.0 || speedFwd < 1.6)) {
      this._bayIdleTimer += delta;
      if (this._bayIdleTimer > 2.6) {
        this.resetToLineup();
        return;
      }
    } else {
      this._bayIdleTimer = 0.0;
    }

    this._finishStep(delta, waveH, hNose, hTail, hRight, hLeft, fwd, faceEnergy);
  }

  _finishStep(delta, waveH, hNose, hTail, hRight, hLeft, fwd, faceEnergy) {
    const pos = this.group.position;
    pos.x = clamp(pos.x + this.velocity.x * delta, -240.0, 240.0);
    pos.z = clamp(pos.z + this.velocity.z * delta, -90.0, 206.0);
    this.deckHeightY = lerp(this.deckHeightY, waveH + 0.045, clamp(delta * 15.0, 0, 1));
    pos.y = this.deckHeightY;

    const halfL = this.boardLength * 0.45;
    const halfW = this.boardWidth * 0.48;
    const speedFactor = clamp(this.velocity.length() / 7.2, 0.15, 1.0);
    const weightShiftPitch = (this.stallInput * 0.18 - this.trimInput * 0.08) * speedFactor;
    const targetPitch = clamp(Math.atan2(hNose - hTail, 2.0 * halfL) + weightShiftPitch, -0.78, 0.72);
    const targetRollWave = Math.atan2(hLeft - hRight, 2.0 * halfW);
    // Deeper, expressive rail bank on the 5'10" twin-fin fish
    const carveBank = -this.armCarveInput * speedFactor * 0.46;
    const targetRoll = clamp(targetRollWave + carveBank, -0.72, 0.72);

    this.visualPitch = lerp(this.visualPitch, targetPitch, clamp(delta * 11.5, 0, 1));
    this.visualRoll = lerp(this.visualRoll, targetRoll, clamp(delta * 11.5, 0, 1));
    this._applyVisualTransform();
    this._updateWakeSpray(delta);

    const speed = this.velocity.length();
    if (this.settings) {
      this.settings.boardSpeedMps = speed;
      this.settings.pumpBoost = this.pumpBoost;
      this.settings.balanceStability = this._balance;
      if (speed > this.settings.topSpeedMps) this.settings.topSpeedMps = speed;
      if (this.isWipedOut) {
        this.settings.rideState = 'WIPEOUT';
      } else if (this.isRidingWave && this.pumpBoost > 0.42) {
        this.settings.rideState = 'CARVING!';
        this.settings.currentRideTime += delta;
        this.settings.currentRideDistance += pos.distanceTo(this._lastFramePos);
      } else if (this.isRidingWave) {
        this.settings.rideState = 'RIDING';
        this.settings.currentRideTime += delta;
        this.settings.currentRideDistance += pos.distanceTo(this._lastFramePos);
      } else if (this.isWaitingOutBack) {
        this.settings.rideState = 'OUT BACK';
      } else if (faceEnergy > 0.14 && this.velocity.dot(fwd) > 2.0) {
        this.settings.rideState = 'DROP-IN';
      } else {
        this.settings.rideState = 'GLIDING';
      }
    }
    this._lastFramePos.copy(pos);
  }

  _applyVisualTransform() {
    this.group.rotation.set(0, this.yaw, 0);
    this.visualRoot.rotation.set(this.visualPitch, 0, this.visualRoll);
  }

  applyBoardSpec(spec) {
    if (!spec) return;
    this._activeBoardId = spec.id;
    this.boardLength = spec.length;
    this.boardWidth = spec.width;
    if (spec.physics) {
      this.gravitySlopeGain = spec.physics.gravitySlopeGain;
      this.planingBoostGain = spec.physics.planingBoostGain;
      this.forwardDragCoeff = spec.physics.forwardDragCoeff;
      this.finLateralGrip = spec.physics.finLateralGrip;
      this.carveTurnGain = spec.physics.carveTurnGain;
      this.yawDamping = spec.physics.yawDamping;
      this.maxSurfSpeed = spec.physics.maxSurfSpeed;
      this._isFinlessDrift = Boolean(spec.physics.finlessDrift);
    }
    for (let i = this.visualRoot.children.length - 1; i >= 0; i--) {
      const child = this.visualRoot.children[i];
      if (child !== this._wakeMesh) {
        this.visualRoot.remove(child);
      }
    }
    this.visualRoot.add(buildQuiverBoardMeshGroup(spec));
  }

  _buildVisual() {
    // 5'10" 1970s Swallowtail Twin-Fin Fish with jewel-like sea-glass & sunset resin tint,
    // laminated cedar stringer, matte surf-wax roughnessMap, and twin bamboo/amber keel fins.
    const hullGeo = this._createSurfboardGeometry();
    const { albedoTex, roughTex } = this._createBoardTextures();

    const hullMat = new THREE.MeshPhysicalMaterial({
      color: albedoTex ? 0xffffff : 0x52c4be,
      map: albedoTex || null,
      roughnessMap: roughTex || null,
      roughness: roughTex ? 1.0 : 0.16,
      metalness: 0.04,
      clearcoat: 0.88,
      clearcoatRoughness: 0.10,
    });
    const hullMesh = new THREE.Mesh(hullGeo, hullMat);
    this.visualRoot.add(hullMesh);

    // Classic resin leash loop plug tucked ahead of the swallowtail V-notch
    const plugMat = new THREE.MeshStandardMaterial({ color: 0x261d16, roughness: 0.50 });
    const leashPlug = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.010, 12), plugMat);
    leashPlug.position.set(0, 0.044, 0.67);
    this.visualRoot.add(leashPlug);

    // Sculpted glassed-on bamboo & honey-amber resin Twin Keel Fins
    const finMat = new THREE.MeshPhysicalMaterial({
      color: 0xb8762c,
      roughness: 0.16,
      metalness: 0.04,
      transparent: true,
      opacity: 0.88,
      clearcoat: 0.85,
    });

    const keelGeo = this._createKeelFinGeometry(0.21, 0.135, 0.011);
    const keelL = new THREE.Mesh(keelGeo, finMat);
    keelL.position.set(-0.165, 0.002, 0.56);
    keelL.rotation.z = 0.095; // 5.4 deg cant
    keelL.rotation.y = 0.052; // 3 deg toe-in

    const keelR = new THREE.Mesh(keelGeo, finMat);
    keelR.position.set(0.165, 0.002, 0.56);
    keelR.rotation.z = -0.095;
    keelR.rotation.y = -0.052;
    this.visualRoot.add(keelL, keelR);
  }

  _createBoardTextures() {
    if (typeof document === 'undefined') return { albedoTex: null, roughTex: null };

    const W = 1024;
    const H = 512;

    // --- 1. Albedo Canvas: 1970s Sea-Glass Turquoise & Sunset Coral Resin Tint ---
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    // Luminous sea-glass turquoise resin base (deeper glass tint along rails!)
    const baseGrad = ctx.createLinearGradient(0, 0, 0, H);
    baseGrad.addColorStop(0.0, '#127a82');
    baseGrad.addColorStop(0.12, '#2bb8b4');
    baseGrad.addColorStop(0.50, '#72ded2');
    baseGrad.addColorStop(0.88, '#2bb8b4');
    baseGrad.addColorStop(1.0, '#127a82');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle fiberglass cloth weave texture
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    for (let x = 0; x < W; x += 6) ctx.fillRect(x, 0, 1, H);
    for (let y = 0; y < H; y += 6) ctx.fillRect(0, y, W, 1);

    // Warm 1970s Morning-of-the-Earth sunset coral & golden-mango diagonal resin nose/tail dip
    ctx.save();
    // Nose golden-apricot tint
    const noseGrad = ctx.createLinearGradient(0, 0, W * 0.28, 0);
    noseGrad.addColorStop(0.0, '#eb6a38');
    noseGrad.addColorStop(0.6, '#f6a742');
    noseGrad.addColorStop(1.0, '#f7d674');
    ctx.fillStyle = noseGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(W * 0.25, 0);
    ctx.lineTo(W * 0.19, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fill();

    // Cream resin pinline separating sunset nose from sea-glass deck
    ctx.strokeStyle = '#fff7e6';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(W * 0.25, 0);
    ctx.lineTo(W * 0.19, H);
    ctx.stroke();

    // Deep sunset-terracotta swallowtail resin dip
    ctx.fillStyle = '#d4522f';
    ctx.beginPath();
    ctx.moveTo(W * 0.78, 0);
    ctx.lineTo(W, 0);
    ctx.lineTo(W, H);
    ctx.lineTo(W * 0.83, H);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#fff7e6';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(W * 0.78, 0);
    ctx.lineTo(W * 0.83, H);
    ctx.stroke();

    // Warm marigold accent stripe ahead of tail dip
    ctx.fillStyle = '#f5be48';
    ctx.beginPath();
    ctx.moveTo(W * 0.735, 0);
    ctx.lineTo(W * 0.768, 0);
    ctx.lineTo(W * 0.818, H);
    ctx.lineTo(W * 0.785, H);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Crisp cream-white perimeter rail pinlines
    ctx.fillStyle = '#fff8ea';
    ctx.fillRect(0, 26, W, 5);
    ctx.fillRect(0, H - 31, W, 5);

    // Laminated dark cedar center stringer
    const cy = H * 0.5;
    const strGrad = ctx.createLinearGradient(0, cy - 10, 0, cy + 10);
    strGrad.addColorStop(0.0, '#442310');
    strGrad.addColorStop(0.5, '#7a4220');
    strGrad.addColorStop(1.0, '#3e200e');
    ctx.fillStyle = strGrad;
    ctx.fillRect(0, cy - 10, W, 20);

    // Vintage 1970s silkscreen shaper laminate medallion on upper deck (readable looking down in VR!)
    ctx.save();
    ctx.translate(W * 0.34, cy);
    ctx.rotate(Math.PI * 0.5);
    ctx.fillStyle = '#183642';
    ctx.beginPath();
    ctx.ellipse(0, 0, 62, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#f6c85e';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#fff7e6';
    ctx.font = 'bold 18px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('GLASS OFF', 0, -7);
    ctx.fillStyle = '#f6c85e';
    ctx.font = 'bold 11px monospace';
    ctx.fillText("5'10\" TWIN FISH", 0, 11);
    ctx.restore();

    // Subtle hand-rubbed surf wax bumps across the stance deck (u in 0.36..0.80)
    for (let i = 0; i < 620; i++) {
      const wx = W * (0.36 + ((i * 73) % 440) / 1000.0);
      const wy = H * (0.14 + ((i * 197) % 720) / 1000.0);
      const r = 1.4 + (i % 4) * 1.3;
      ctx.fillStyle = `rgba(255, 252, 245, ${(0.11 + (i % 5) * 0.03).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(wx, wy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- 2. Roughness Map Canvas: liquid-glass gloss rails (dark) vs matte waxed stance (light) ---
    const rc = document.createElement('canvas');
    rc.width = 512;
    rc.height = 256;
    const rctx = rc.getContext('2d');
    rctx.fillStyle = '#202020'; // High-gloss resin glassing (~0.13 roughness)
    rctx.fillRect(0, 0, 512, 256);

    for (let i = 0; i < 1150; i++) {
      const wx = 512 * (0.36 + ((i * 79) % 440) / 1000.0);
      const wy = 256 * (0.15 + ((i * 193) % 700) / 1000.0);
      const r = 2.0 + (i % 5) * 1.7;
      rctx.fillStyle = `rgba(210, 210, 210, ${(0.34 + (i % 4) * 0.12).toFixed(2)})`;
      rctx.beginPath();
      rctx.arc(wx, wy, r, 0, Math.PI * 2);
      rctx.fill();
    }

    const albedoTex = new THREE.CanvasTexture(c);
    albedoTex.colorSpace = THREE.SRGBColorSpace;
    albedoTex.anisotropy = 4;

    const roughTex = new THREE.CanvasTexture(rc);
    roughTex.anisotropy = 4;

    return { albedoTex, roughTex };
  }

  _createKeelFinGeometry(baseLen, depth, thick) {
    // Classic wide-base, low-aspect 1970s twin keel fin
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.bezierCurveTo(baseLen * 0.25, -depth * 0.58, baseLen * 0.65, -depth * 1.02, baseLen * 1.08, -depth * 0.94);
    shape.bezierCurveTo(baseLen * 1.04, -depth * 0.56, baseLen * 0.96, -depth * 0.20, baseLen * 0.90, 0);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: thick,
      bevelEnabled: true,
      bevelThickness: thick * 0.26,
      bevelSize: thick * 0.22,
      bevelSegments: 2,
    });
    geo.translate(-baseLen * 0.42, 0, -thick * 0.5);
    geo.rotateY(-Math.PI * 0.5);
    geo.computeVertexNormals();
    return geo;
  }

  _createSurfboardGeometry() {
    // 14-station x 24-ring lofted 5'10" retro twin-fin fish with sculpted V swallowtail notch!
    const stations = [
      { z: -0.90, hw: 0.040, rk: 0.095, th: 0.022 },
      { z: -0.82, hw: 0.140, rk: 0.062, th: 0.042 },
      { z: -0.70, hw: 0.212, rk: 0.036, th: 0.056 },
      { z: -0.54, hw: 0.256, rk: 0.016, th: 0.068 },
      { z: -0.34, hw: 0.272, rk: 0.004, th: 0.074 }, // Wide chest sweet spot
      { z: -0.12, hw: 0.270, rk: 0.000, th: 0.074 },
      { z:  0.10, hw: 0.264, rk: 0.001, th: 0.072 },
      { z:  0.30, hw: 0.252, rk: 0.004, th: 0.066 },
      { z:  0.48, hw: 0.236, rk: 0.010, th: 0.058 },
      { z:  0.64, hw: 0.214, rk: 0.018, th: 0.048 },
      { z:  0.76, hw: 0.186, rk: 0.026, th: 0.036 },
      { z:  0.86, hw: 0.148, rk: 0.034, th: 0.022 },
    ];
    const ringPts = 24;
    const zMin = stations[0].z;
    const zMax = stations[stations.length - 1].z;

    const verts = [];
    const uvs = [];
    const indices = [];

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const u = (st.z - zMin) / (zMax - zMin);
      const ht = st.th * 0.5;
      // Swallowtail V-notch sculpt near the tail stations
      const tailFactor = clamp((st.z - 0.56) / (zMax - 0.56), 0.0, 1.0);
      for (let j = 0; j < ringPts; j++) {
        const ang = (j / ringPts) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const x = ca * st.hw;
        let y = sa * ht + st.rk;
        if (sa > 0) y = lerp(y, st.rk + ht * 0.88, 0.42);
        else y = lerp(y, st.rk - ht * 0.84, 0.24);

        // Pull centerline forward at the tail to carve an authentic swallowtail V-notch!
        const centerProximity = clamp(1.0 - Math.abs(ca) / 0.72, 0.0, 1.0);
        const zNotch = st.z - tailFactor * tailFactor * centerProximity * 0.16;

        verts.push(x, y, zNotch);
        const v = (x / Math.max(st.hw, 0.04)) * 0.46 + 0.5;
        uvs.push(clamp(u, 0, 1), clamp(v, 0, 1));
      }
    }

    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < ringPts; j++) {
        const jn = (j + 1) % ringPts;
        const a = i * ringPts + j;
        const b = (i + 1) * ringPts + j;
        const c = (i + 1) * ringPts + jn;
        const d = i * ringPts + jn;
        indices.push(a, c, b);
        indices.push(a, d, c);
      }
    }

    const noseIdx = verts.length / 3;
    verts.push(0, stations[0].rk + 0.006, zMin - 0.018);
    uvs.push(0.0, 0.5);
    for (let j = 0; j < ringPts; j++) {
      const jn = (j + 1) % ringPts;
      indices.push(noseIdx, j, jn);
    }

    const tailIdx = verts.length / 3;
    const last = stations.length - 1;
    verts.push(0, stations[last].rk + 0.004, zMax - 0.16);
    uvs.push(0.92, 0.5);
    for (let j = 0; j < ringPts; j++) {
      const jn = (j + 1) % ringPts;
      indices.push(tailIdx, last * ringPts + jn, last * ringPts + j);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }

  _buildWakeSpray() {
    // Expressive tropical sea-mist & cutback fan spray throwing wide arcs on hard carves!
    this._wakeCount = 64;
    const geo = new THREE.IcosahedronGeometry(0.082, 0);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfff5e8,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    this._wakeMesh = new THREE.InstancedMesh(geo, mat, this._wakeCount);
    this._wakeMesh.frustumCulled = false;
    this._wakeData = [];
    for (let i = 0; i < this._wakeCount; i++) {
      this._wakeData.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: Math.random() });
    }
    this._dummy = new THREE.Object3D();
    this.visualRoot.add(this._wakeMesh);
  }

  _updateWakeSpray(delta) {
    const speed = this.velocity.length();
    const stall = clamp(this.stallInput, 0.0, 1.0);
    const carveMag = Math.abs(this.armCarveInput);
    const carveDir = Math.sign(this.armCarveInput || 0);
    const active = speed > 2.2 && !this.isWipedOut;

    for (let i = 0; i < this._wakeCount; i++) {
      const w = this._wakeData[i];
      w.life += delta * (2.1 + stall * 0.8 + carveMag * 0.7);
      if (w.life >= 1.0 && active) {
        // Fan spray erupts from the outside rail & swallowtail tips when carving hard!
        const fanBias = carveMag > 0.25 ? -carveDir * (0.24 + carveMag * 0.28) : 0.0;
        w.pos.set(
          fanBias + (Math.random() - 0.5) * (0.36 + stall * 0.24),
          0.02,
          0.62 + Math.random() * 0.24
        );
        w.vel.set(
          fanBias * (2.4 + speed * 0.22) + (Math.random() - 0.5) * (1.4 + stall * 1.2),
          0.75 + Math.random() * 1.35 + carveMag * 1.25 + stall * 1.15,
          1.2 + speed * 0.32 + stall * 0.85
        );
        w.life = 0.0;
      } else {
        w.vel.y -= 6.6 * delta;
        w.pos.addScaledVector(w.vel, delta);
      }
      const sc = active
        ? Math.sin(Math.min(w.life, 1.0) * Math.PI) * (1.15 + carveMag * 0.85 + stall * 0.75)
        : 0.001;
      this._dummy.position.copy(w.pos);
      this._dummy.scale.setScalar(Math.max(sc, 0.001));
      this._dummy.updateMatrix();
      this._wakeMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this._wakeMesh.instanceMatrix.needsUpdate = true;
  }
}
