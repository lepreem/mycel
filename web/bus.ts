// Lets the editor's plain-DOM pieces ask the React side to show something.
type Handler = (data: any) => void;
const handlers = new Map<string, Set<Handler>>();
export const bus = {
  on(name: string, fn: Handler) {
    const set = handlers.get(name) ?? new Set();
    handlers.set(name, set.add(fn));
    return () => void set.delete(fn);
  },
  emit(name: string, data?: any) { handlers.get(name)?.forEach((fn) => fn(data)); },
};
