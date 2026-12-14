// Keeps a polled value's object identity while its contents stay the same.
//
// Every poll of GET /public/live/:slug parses a brand-new JSON object, so the
// org config (stops, routes) is a new reference every 5 s even though it
// almost never changes. LiveMap's effects are keyed on that reference, and a
// new one makes them tear down and redraw every route line and stop pin (and
// close an open stop label). Reusing the previous object when nothing changed
// lets those effects skip.

/** `previous` if it has the same JSON as `next`, otherwise `next`. */
export function reuseIfUnchanged<T>(previous: T | null, next: T): T {
  if (previous === null) return next;
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}
