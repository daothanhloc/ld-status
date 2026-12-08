// Holds the latest usage / weather / media / board state and tells subscribers when
// any part actually changes.
export function createStateHub() {
  const parts = { usage: null, weather: null, media: null, board: null };
  const subs = new Set();

  return {
    set(part, value) {
      if (JSON.stringify(parts[part]) === JSON.stringify(value)) return;
      parts[part] = value;
      for (const fn of subs) fn();
    },
    snapshot() {
      return { ...parts, serverTime: Date.now() };
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
