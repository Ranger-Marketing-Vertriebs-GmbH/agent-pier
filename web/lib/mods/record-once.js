// A boundary records a crash of its component once: React may report the same error again
// (StrictMode renders twice, a retry throws again). A new component, after an update,
// may be recorded again.
export function recordOnce(boundary, registry, modId, where, error) {
  if (boundary.recordedFor === boundary.props.component) return;
  boundary.recordedFor = boundary.props.component;
  registry.fail(modId, where, error);
}
