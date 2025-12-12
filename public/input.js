export function createMovementState() {
  return {
    forward: 0,
    right: 0,
    brake: 0,
    reset: false,
    accelerateForce: { value: 0, min: -30, max: 30, step: 1 },
    brakeForce: { value: 0, min: 0, max: 1, step: 0.05 }
  };
}

export function bindInput(movement) {
  function onKeyDown(event) {
    if (event.key === 'w' || event.key === 'ArrowUp') movement.forward = -1;
    if (event.key === 's' || event.key === 'ArrowDown') movement.forward = 1;
    if (event.key === 'a' || event.key === 'ArrowLeft') movement.right = 1;
    if (event.key === 'd' || event.key === 'ArrowRight') movement.right = -1;
    if (event.key === 'r') movement.reset = true;
    if (event.key === ' ') movement.brake = 1;
  }

  function onKeyUp(event) {
    if (event.key === 'w' || event.key === 's' || event.key === 'ArrowUp' || event.key === 'ArrowDown') movement.forward = 0;
    if (event.key === 'a' || event.key === 'd' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') movement.right = 0;
    if (event.key === 'r') movement.reset = false;
    if (event.key === ' ') movement.brake = 0;
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
  };
}
