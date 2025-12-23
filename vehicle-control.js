function clamp(value, min, max) {
  return Math.min(Math.max(value ?? 0, min), max);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function createMovementState({ engineForceMax, engineForceStep }) {
  return {
    forward: 0,
    right: 0,
    brake: 0,
    reset: false,
    accelerateForce: { value: 0, min: -engineForceMax, max: engineForceMax, step: engineForceStep },
    brakeForce: { value: 0, min: 0, max: 1, step: 0.05 }
  };
}

function updateCarControl(
  vehicle,
  movementInput,
  {
    spawn,
    engineWheelIndices = [0, 1, 2, 3],
    steerWheelIndices = [0, 1],
    brakeWheelIndices = [0, 1, 2, 3],
    steerAngle = Math.PI / 4,
    steerSpeedFactor = 0,
    steerMinFactor = 0.35,
    steerLerp = 0.25,
    invertSteering = true
  }
) {
  const { chassis, vehicleController, movement } = vehicle;
  if (!chassis || !vehicleController || !movement) return;

  const { forward, right, brake, reset } = movementInput;

  if (reset) {
    chassis.setTranslation({ x: spawn.x, y: spawn.y, z: spawn.z }, true);
    chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

    // Clear all wheel outputs so the vehicle doesn't keep driving/steering after teleport.
    const wheelSet = new Set();
    engineWheelIndices.forEach((i) => wheelSet.add(i));
    steerWheelIndices.forEach((i) => wheelSet.add(i));
    brakeWheelIndices.forEach((i) => wheelSet.add(i));
    wheelSet.forEach((i) => {
      vehicleController.setWheelEngineForce(i, 0);
      vehicleController.setWheelBrake(i, 0);
      vehicleController.setWheelSteering(i, 0);
    });

    movement.accelerateForce.value = 0;
    movement.brakeForce.value = 0;
    return;
  }

  let accelerateForce = 0;

  if (forward < 0) {
    accelerateForce = movement.accelerateForce.value - movement.accelerateForce.step;
    if (accelerateForce < movement.accelerateForce.min) accelerateForce = movement.accelerateForce.min;
  } else if (forward > 0) {
    accelerateForce = movement.accelerateForce.value + movement.accelerateForce.step;
    if (accelerateForce > movement.accelerateForce.max) accelerateForce = movement.accelerateForce.max;
  }

  movement.accelerateForce.value = accelerateForce;

  let brakeForce = 0;
  if (brake > 0) {
    brakeForce = movement.brakeForce.value + movement.brakeForce.step;
    if (brakeForce > movement.brakeForce.max) brakeForce = movement.brakeForce.max;
  }
  movement.brakeForce.value = brakeForce;

  const engineForce = accelerateForce;
  engineWheelIndices.forEach((i) => vehicleController.setWheelEngineForce(i, engineForce));

  // Reduce max steering at higher speeds (more realistic stability).
  let speed = 0;
  try {
    const v = typeof chassis.linvel === 'function' ? chassis.linvel() : null;
    if (v && typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number') {
      speed = Math.hypot(v.x, v.y, v.z);
    }
  } catch (_) {}

  const speedScale = steerSpeedFactor > 0 ? 1 / (1 + speed * steerSpeedFactor) : 1;
  const minScale = Math.min(1, Math.max(0, steerMinFactor));
  const effectiveSteerAngle = steerAngle * Math.max(minScale, speedScale);

  const currentSteering = vehicleController.wheelSteering(steerWheelIndices[0] ?? 0);
  const steerDirection = invertSteering ? -right : right;
  const steering = lerp(currentSteering, effectiveSteerAngle * steerDirection, steerLerp);
  steerWheelIndices.forEach((i) => vehicleController.setWheelSteering(i, steering));

  const wheelBrake = brake * brakeForce;
  brakeWheelIndices.forEach((i) => vehicleController.setWheelBrake(i, wheelBrake));
}

module.exports = {
  clamp,
  lerp,
  createMovementState,
  updateCarControl
};
