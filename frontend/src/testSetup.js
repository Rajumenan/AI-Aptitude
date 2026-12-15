import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

// Node 25 provides a stub global localStorage when --localstorage-file is invalid;
// ensure a standard Web Storage API is available in jsdom tests.
const createMemoryStorage = () => {
  let store = {};
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
    setItem: (key, value) => {
      store[String(key)] = String(value);
    },
    removeItem: (key) => {
      delete store[String(key)];
    },
    clear: () => {
      store = {};
    },
    key: (index) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
};

if (typeof globalThis.localStorage?.clear !== 'function') {
  const storage = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, writable: true, configurable: true });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { value: storage, writable: true, configurable: true });
  }
}

if (typeof globalThis.sessionStorage?.clear !== 'function') {
  const sessionMem = createMemoryStorage();
  Object.defineProperty(globalThis, 'sessionStorage', { value: sessionMem, writable: true, configurable: true });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'sessionStorage', { value: sessionMem, writable: true, configurable: true });
  }
}
