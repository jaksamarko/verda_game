const path = require('path');
const { createEnv } = require('./server-env');

const CLIENT_ENV_PATH = path.join(__dirname, 'public', 'env.json');

function loadPhysicsConfig() {
  const env = createEnv({ clientEnvPath: CLIENT_ENV_PATH });

  return {
    CLIENT_ENV_PATH,

    VEHICLE_LINEAR_DAMPING: env.number('VEHICLE_LINEAR_DAMPING', 0.5),
    VEHICLE_ANGULAR_DAMPING: env.number('VEHICLE_ANGULAR_DAMPING', 0.5),
    VEHICLE_ENGINE_FORCE_MAX: env.number('VEHICLE_ENGINE_FORCE_MAX', 60),
    VEHICLE_ENGINE_FORCE_STEP: env.number('VEHICLE_ENGINE_FORCE_STEP', 1),

    // Steering tuning
    STEER_ANGLE_MAX: env.number('STEER_ANGLE_MAX', Math.PI / 6),
    STEER_SPEED_REDUCTION: env.number('STEER_SPEED_REDUCTION', 0.08),
    STEER_MIN_FACTOR: env.number('STEER_MIN_FACTOR', 0.35),

    // Wheel tuning (Rapier vehicle controller uses raycast suspension, so these directly affect ride height).
    WHEEL_SUSPENSION_REST_LENGTH: env.number('WHEEL_SUSPENSION_REST_LENGTH', 0.45),
    WHEEL_RADIUS: env.number('WHEEL_RADIUS', 0.25),
    WHEEL_CONNECTION_Y: env.number('WHEEL_CONNECTION_Y', 0),
    WHEEL_SUSPENSION_STIFFNESS: env.number('WHEEL_SUSPENSION_STIFFNESS', 24.0),
    WHEEL_MAX_SUSPENSION_TRAVEL: env.number('WHEEL_MAX_SUSPENSION_TRAVEL', 0.35),

    // When enabled, derive wheel connection points from the car GLB wheel node positions.
    AUTO_WHEELS_FROM_MODEL: env.bool('AUTO_WHEELS_FROM_MODEL', true),
    DEBUG_LOG_WHEELS: env.bool('DEBUG_LOG_WHEELS', false),

    INVERT_STEERING: env.bool('INVERT_STEERING', true),

    PLAYER_SPAWN_X_OFFSET: env.number('PLAYER_SPAWN_X', 0),
    PLAYER_SPAWN_Y: env.number('PLAYER_SPAWN_Y', 1),
    PLAYER_SPAWN_Z: env.number('PLAYER_SPAWN_Z', 0)
  };
}

module.exports = {
  CLIENT_ENV_PATH,
  loadPhysicsConfig
};
