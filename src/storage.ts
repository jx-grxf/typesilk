export class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

// Chromium throws on the first touch of localStorage when the person blocks site data, a switch
// Opera GX and Brave keep close at hand. The app then runs on memory and forgets on reload.
export const browserStorage: Storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return new MemoryStorage();
  }
})();
